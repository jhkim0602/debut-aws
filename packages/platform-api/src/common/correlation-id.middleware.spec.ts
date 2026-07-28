import { CorrelationIdMiddleware } from './correlation-id.middleware';
import { Request, Response } from 'express';

describe('CorrelationIdMiddleware', () => {
  let middleware: CorrelationIdMiddleware;
  let mockRequest: Partial<Request>;
  let mockResponse: Partial<Response>;
  let nextFunction: jest.Mock;

  beforeEach(() => {
    middleware = new CorrelationIdMiddleware();
    mockRequest = {
      headers: {},
    };
    mockResponse = {
      setHeader: jest.fn(),
    };
    nextFunction = jest.fn();
  });

  it('should generate a correlation ID when none is provided', () => {
    middleware.use(mockRequest as Request, mockResponse as Response, nextFunction);

    expect(mockRequest.headers!['x-correlation-id']).toBeDefined();
    expect(mockRequest.headers!['x-correlation-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'x-correlation-id',
      mockRequest.headers!['x-correlation-id'],
    );
    expect(nextFunction).toHaveBeenCalled();
  });

  it('should preserve existing correlation ID from request', () => {
    mockRequest.headers = { 'x-correlation-id': 'existing-id-123' };

    middleware.use(mockRequest as Request, mockResponse as Response, nextFunction);

    expect(mockRequest.headers['x-correlation-id']).toBe('existing-id-123');
    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'x-correlation-id',
      'existing-id-123',
    );
    expect(nextFunction).toHaveBeenCalled();
  });

  it('should set correlation ID on response header', () => {
    middleware.use(mockRequest as Request, mockResponse as Response, nextFunction);

    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'x-correlation-id',
      expect.any(String),
    );
  });

  it('should call next()', () => {
    middleware.use(mockRequest as Request, mockResponse as Response, nextFunction);

    expect(nextFunction).toHaveBeenCalledTimes(1);
  });

  it('should generate unique IDs for different requests', () => {
    const request1: Partial<Request> = { headers: {} };
    const request2: Partial<Request> = { headers: {} };

    middleware.use(request1 as Request, mockResponse as Response, nextFunction);
    middleware.use(request2 as Request, mockResponse as Response, nextFunction);

    expect(request1.headers!['x-correlation-id']).not.toBe(
      request2.headers!['x-correlation-id'],
    );
  });
});
